// A load for a playback-hub speaker (`speaker-<colour>`, `type: speaker`) is a
// hub play command, not a screen wake-and-load: no power, no readiness check,
// no prewarm, no WebSocket delivery. See HubSpeakerLoad.mjs.
import { describe, it, expect, vi } from 'vitest';
import { contentRequiresCamera } from '../../../5_composition/policies/contentRequiresCamera.mjs';
import { WakeAndLoadService } from './WakeAndLoadService.mjs';
import { HubSpeakerLoad } from './HubSpeakerLoad.mjs';
import { idleScreenGateway } from '../../../../../tests/_lib/idleScreenGateway.mjs';
import { testApplicationRuntime } from '../../../../../tests/_lib/applicationRuntime.mjs';

const logger = () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() });

function speakerDevice(id = 'speaker-grey') {
  return {
    id,
    type: 'speaker',
    hasCapability: vi.fn(() => false),
    powerOn: vi.fn(),
    setVolume: vi.fn(),
    prepareForContent: vi.fn(),
    loadContent: vi.fn(),
  };
}

function screenDevice(id = 'test-screen') {
  return {
    id,
    type: 'linux-pc',
    screenPath: `/screen/${id}`,
    hasCapability: vi.fn((cap) => cap === 'contentControl'),
    powerOn: vi.fn(),
    setVolume: vi.fn().mockResolvedValue({ ok: true }),
    prepareForContent: vi.fn().mockResolvedValue({ ok: true, coldRestart: false, cameraAvailable: true }),
    loadContent: vi.fn().mockResolvedValue({ ok: true }),
  };
}

function makeService({ device, execute, prewarmService = null }) {
  const sendHubCommand = { execute: vi.fn(execute ?? (async ({ target }) => ({ applied: [target], skipped: [] }))) };
  const publishProgress = vi.fn();
  const readinessPolicy = { isReady: vi.fn() };
  const svc = new WakeAndLoadService({
    contentRequiresCamera,
    ...testApplicationRuntime(),
    deviceService: { get: vi.fn().mockReturnValue(device) },
    readinessPolicy,
    screenGateway: idleScreenGateway({ publishProgress }),
    prewarmService,
    hubSpeakerLoad: new HubSpeakerLoad({ sendHubCommand, clock: { now: () => Date.now() }, logger: logger() }),
    logger: logger(),
  });
  return { svc, sendHubCommand, publishProgress, readinessPolicy };
}

const steps = (publishProgress) => publishProgress.mock.calls.map(([e]) => `${e.step}:${e.status}`);

describe('WakeAndLoadService: a load for a hub speaker', () => {
  it('plays through the hub command with the colour and the content id, and runs no screen step', async () => {
    const device = speakerDevice();
    const prewarmService = { prewarm: vi.fn() };
    const { svc, sendHubCommand, publishProgress, readinessPolicy } = makeService({ device, prewarmService });
    const itemAction = { kind: 'playNow', operationId: 'op-1', tappedAt: 1, item: { contentId: 'plex:100001', title: 'Test playlist' } };

    const result = await svc.execute('speaker-grey', { play: 'plex:100001', itemAction: JSON.stringify(itemAction) }, { dispatchId: 'd-1' });

    expect(sendHubCommand.execute).toHaveBeenCalledTimes(1);
    expect(sendHubCommand.execute).toHaveBeenCalledWith({ action: 'play', target: 'grey', contentId: 'plex:100001', volume: null });
    expect(device.powerOn).not.toHaveBeenCalled();
    expect(device.prepareForContent).not.toHaveBeenCalled();
    expect(device.loadContent).not.toHaveBeenCalled();
    expect(readinessPolicy.isReady).not.toHaveBeenCalled();
    expect(prewarmService.prewarm).not.toHaveBeenCalled();
    expect(result).toMatchObject({ ok: true, deviceId: 'speaker-grey', dispatchId: 'd-1', delivery: 'playback-hub' });
    // The Media app's progress line gets every step, the inapplicable ones marked skipped.
    expect(steps(publishProgress)).toEqual([
      'power:skipped', 'verify:skipped', 'volume:skipped', 'prepare:skipped', 'prewarm:skipped',
      'load:running', 'load:done',
    ]);
    expect(publishProgress.mock.calls.every(([e]) => e.dispatchId === 'd-1' && e.deviceId === 'speaker-grey')).toBe(true);
  });

  it('takes the content id from a plain play query, and the volume when one is asked', async () => {
    const { svc, sendHubCommand, publishProgress } = makeService({ device: speakerDevice() });
    const result = await svc.execute('speaker-grey', { play: 'plex:100002', volume: '35' });
    expect(sendHubCommand.execute).toHaveBeenCalledWith({ action: 'play', target: 'grey', contentId: 'plex:100002', volume: 35 });
    expect(result.ok).toBe(true);
    expect(steps(publishProgress)).toContain('volume:done');
  });

  it('a colour the hub skipped is a refusal with the hub reason, and nothing is retried', async () => {
    const { svc, sendHubCommand, publishProgress } = makeService({
      device: speakerDevice(),
      execute: async () => ({ applied: [], skipped: [{ color: 'grey', reason: 'contention' }] }),
    });
    const result = await svc.execute('speaker-grey', { play: 'plex:100001' });
    expect(result.ok).toBe(false);
    expect(result.failedStep).toBe('load');
    expect(result.error).toMatch(/contention/);
    expect(steps(publishProgress).at(-1)).toBe('load:failed');
    expect(publishProgress.mock.calls.at(-1)[0].error).toBe(result.error);
    expect(sendHubCommand.execute).toHaveBeenCalledTimes(1);
  });

  it('a hub error is a refusal carrying the hub error text', async () => {
    const hubError = Object.assign(new Error('playback hub /api/play returned 409'), {
      name: 'InfrastructureError', context: { status: 409, body: { ok: false, error: 'grey is in use by a schedule' } },
    });
    const { svc } = makeService({ device: speakerDevice(), execute: async () => { throw hubError; } });
    const result = await svc.execute('speaker-grey', { play: 'plex:100001' });
    expect(result).toMatchObject({ ok: false, failedStep: 'load', error: 'grey is in use by a schedule' });
  });

  it('a hub error without a body falls back to its message', async () => {
    const { svc } = makeService({ device: speakerDevice(), execute: async () => { throw new Error('playback hub timed out'); } });
    const result = await svc.execute('speaker-grey', { play: 'plex:100001' });
    expect(result).toMatchObject({ ok: false, failedStep: 'load', error: 'playback hub timed out' });
  });

  it('an add or play-next is refused: a speaker has no queue to add to', async () => {
    const { svc, sendHubCommand } = makeService({ device: speakerDevice() });
    const itemAction = { kind: 'add', operationId: 'op-2', tappedAt: 1, item: { contentId: 'plex:100003' } };
    const result = await svc.execute('speaker-grey', { queue: 'plex:100003', op: 'add', itemAction });
    expect(sendHubCommand.execute).not.toHaveBeenCalled();
    expect(result).toMatchObject({ ok: false, failedStep: 'load' });
    expect(result.error).toMatch(/speaker/i);
  });

  it('a load with nothing to play is refused without calling the hub', async () => {
    const { svc, sendHubCommand } = makeService({ device: speakerDevice() });
    const result = await svc.execute('speaker-grey', { open: 'menu' });
    expect(sendHubCommand.execute).not.toHaveBeenCalled();
    expect(result.ok).toBe(false);
  });

  it('a hand-off (adopt snapshot) to a speaker is refused without calling the hub', async () => {
    const { svc, sendHubCommand } = makeService({ device: speakerDevice() });
    const result = await svc.execute('speaker-grey', {}, { dispatchId: 'd-3', adoptSnapshot: { currentItem: { contentId: 'plex:1' } } });
    expect(sendHubCommand.execute).not.toHaveBeenCalled();
    expect(result).toMatchObject({ ok: false, failedStep: 'load' });
  });

  it('an undone tap is not sent to the hub', async () => {
    const { svc, sendHubCommand } = makeService({ device: speakerDevice() });
    const result = await svc.execute('speaker-grey', { play: 'plex:100001' }, { isCancelled: () => true });
    expect(sendHubCommand.execute).not.toHaveBeenCalled();
    expect(result).toMatchObject({ ok: false, cancelled: true });
  });

  it('a screen device still runs the screen steps and never calls the hub', async () => {
    const device = screenDevice();
    const { svc, sendHubCommand, publishProgress } = makeService({ device });
    await svc.execute('test-screen', { play: 'plex:100001' });
    expect(sendHubCommand.execute).not.toHaveBeenCalled();
    expect(device.prepareForContent).toHaveBeenCalled();
    expect(steps(publishProgress)[0]).toBe('power:running');
  });

  it('a speaker-named device that is not a speaker is treated as a screen', async () => {
    const device = { ...screenDevice('speaker-oddball') };
    const { svc, sendHubCommand } = makeService({ device });
    await svc.execute('speaker-oddball', { play: 'plex:100001' });
    expect(sendHubCommand.execute).not.toHaveBeenCalled();
    expect(device.prepareForContent).toHaveBeenCalled();
  });
});
