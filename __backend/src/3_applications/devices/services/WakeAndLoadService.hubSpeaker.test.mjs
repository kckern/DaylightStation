// A load for a playback-hub speaker (`speaker-<colour>`, `type: speaker`) is a
// hub play command, not a screen wake-and-load. These run the real
// SendHubCommand over a fake hub gateway, so the hub's answers reach the load
// the way they do in production (see HubSpeakerLoad.mjs).
import { describe, it, expect, vi } from 'vitest';
import { contentRequiresCamera } from '../../../5_composition/policies/contentRequiresCamera.mjs';
import { WakeAndLoadService } from './WakeAndLoadService.mjs';
import { HubSpeakerLoad } from './HubSpeakerLoad.mjs';
import { InfrastructureError } from '../../../0_system/utils/errors/InfrastructureError.mjs';
import { ValidationError } from '../../../2_domains/core/errors/ValidationError.mjs';
import { SendHubCommand } from '../../../../../__app_modules/media/media/server/application/playback-hub/usecases/SendHubCommand.mjs';
import { FakeHubConfigRepository } from '../../../../../__app_modules/media/media/server/application/playback-hub/test/FakeHubConfigRepository.mjs';
import { HubConfig } from '../../../../../__app_modules/media/media/server/domain/playback-hub/entities/HubConfig.mjs';
import { HubDevice } from '../../../../../__app_modules/media/media/server/domain/playback-hub/entities/HubDevice.mjs';
import { SlotPosition } from '../../../../../__app_modules/media/media/server/domain/playback-hub/value-objects/SlotPosition.mjs';
import { SlotColor } from '../../../../../__app_modules/media/media/server/domain/playback-hub/value-objects/SlotColor.mjs';
import { SlotClass } from '../../../../../__app_modules/media/media/server/domain/playback-hub/value-objects/SlotClass.mjs';
import { VolumeBounds } from '../../../../../__app_modules/media/media/server/domain/playback-hub/value-objects/VolumeBounds.mjs';
import { idleScreenGateway } from '../../../../../tests/_lib/idleScreenGateway.mjs';
import { testApplicationRuntime } from '../../../../../tests/_lib/applicationRuntime.mjs';

const logger = () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() });

function hubConfig() {
  return new HubConfig({ devices: [
    new HubDevice({ position: new SlotPosition(5), color: new SlotColor('grey'), mac: 'AA:BB:CC:00:00:05',
      class: new SlotClass('public'), haEntityId: 'switch.test_light', volumeBounds: new VolumeBounds({}) }),
  ] });
}

/** A hub gateway answering with plain {applied, skipped} (any reason code, with or without message), or throwing. */
function fakeGateway(answer, { features = [] } = {}) {
  const calls = [];
  return {
    calls,
    // What the hub's /api/features said (SendHubCommand.supports reads it).
    features,
    async sendCommand(playCommand, targets) {
      calls.push({ playCommand, colors: targets.map((d) => d.color.value) });
      return typeof answer === 'function' ? answer(playCommand, targets) : answer;
    },
  };
}

function speakerDevice(id = 'speaker-grey') {
  return { id, type: 'speaker', hasCapability: vi.fn(() => false), powerOn: vi.fn(), setVolume: vi.fn(),
    prepareForContent: vi.fn(), loadContent: vi.fn() };
}

function screenDevice(id = 'test-screen') {
  return {
    id, type: 'linux-pc', screenPath: `/screen/${id}`,
    hasCapability: vi.fn((cap) => cap === 'contentControl'),
    powerOn: vi.fn(), setVolume: vi.fn().mockResolvedValue({ ok: true }),
    prepareForContent: vi.fn().mockResolvedValue({ ok: true, coldRestart: false, cameraAvailable: true }),
    loadContent: vi.fn().mockResolvedValue({ ok: true }),
  };
}

/**
 * @param {Object} p
 * @param {Object} [p.gateway] fake hub gateway, run through the real SendHubCommand
 * @param {Object|null} [p.sendHubCommand] a stand-in use case (null = no hub configured)
 */
function makeService({ device = speakerDevice(), gateway = fakeGateway({ applied: ['grey'], skipped: [] }), sendHubCommand, prewarmService = null } = {}) {
  const repo = new FakeHubConfigRepository();
  repo.setConfig(hubConfig());
  const useCase = sendHubCommand !== undefined ? sendHubCommand
    : new SendHubCommand({ headsetHubGateway: gateway, hubConfigRepository: repo, logger: logger() });
  const publishProgress = vi.fn();
  const readinessPolicy = { isReady: vi.fn() };
  const svc = new WakeAndLoadService({
    contentRequiresCamera,
    ...testApplicationRuntime(),
    deviceService: { get: vi.fn().mockReturnValue(device) },
    readinessPolicy,
    screenGateway: idleScreenGateway({ publishProgress }),
    prewarmService,
    hubSpeakerLoad: new HubSpeakerLoad({ sendHubCommand: useCase, clock: { now: () => Date.now() }, logger: logger() }),
    logger: logger(),
  });
  return { svc, gateway, publishProgress, readinessPolicy, device };
}

const steps = (publishProgress) => publishProgress.mock.calls.map(([e]) => `${e.step}:${e.status}`);
const play = (svc, query = { play: 'plex:100001' }, options) => svc.execute('speaker-grey', query, options);

describe('WakeAndLoadService: a load for a hub speaker', () => {
  it('applied: plays through the hub with the colour and content id, and runs no screen step', async () => {
    const prewarmService = { prewarm: vi.fn() };
    const { svc, gateway, publishProgress, readinessPolicy, device } = makeService({ prewarmService });
    const itemAction = { kind: 'playNow', operationId: 'op-1', tappedAt: 1, item: { contentId: 'plex:100001', title: 'Test playlist' } };

    const result = await play(svc, { play: 'plex:100001', itemAction: JSON.stringify(itemAction) }, { dispatchId: 'd-1' });

    expect(gateway.calls).toHaveLength(1);
    expect(gateway.calls[0].colors).toEqual(['grey']);
    expect(gateway.calls[0].playCommand.action).toBe('play');
    expect(gateway.calls[0].playCommand.queue.toString()).toBe('plex:100001');
    expect(device.powerOn).not.toHaveBeenCalled();
    expect(device.prepareForContent).not.toHaveBeenCalled();
    expect(device.loadContent).not.toHaveBeenCalled();
    expect(readinessPolicy.isReady).not.toHaveBeenCalled();
    expect(prewarmService.prewarm).not.toHaveBeenCalled();
    expect(result).toMatchObject({ ok: true, deviceId: 'speaker-grey', dispatchId: 'd-1', delivery: 'playback-hub' });
    expect(result.hubAck).toBe('applied');
    expect(steps(publishProgress)).toEqual([
      'power:skipped', 'verify:skipped', 'volume:skipped', 'prepare:skipped', 'prewarm:skipped',
      'load:running', 'load:done',
    ]);
    expect(publishProgress.mock.calls.every(([e]) => e.dispatchId === 'd-1' && e.deviceId === 'speaker-grey')).toBe(true);
  });

  it('takes a bare Plex key, and the volume when one is asked', async () => {
    const { svc, gateway, publishProgress } = makeService();
    const result = await play(svc, { plex: '100002', volume: '35' });
    expect(gateway.calls[0].playCommand.queue.toString()).toBe('plex:100002');
    expect(gateway.calls[0].playCommand.volume).toBe(35);
    expect(result.ok).toBe(true);
    expect(steps(publishProgress)).toContain('volume:done');
  });

  it('contention (older hubs, a 409): a refusal in plain words, never a code', async () => {
    const { svc, publishProgress } = makeService({ gateway: fakeGateway({ applied: [], skipped: [{ color: 'grey', reason: 'contention' }] }) });
    const result = await play(svc);
    expect(result).toMatchObject({ ok: false, failedStep: 'load', refusal: 'contention', error: 'The speaker is busy with another request' });
    expect(steps(publishProgress).at(-1)).toBe('load:failed');
    expect(publishProgress.mock.calls.at(-1)[0].error).toBe(result.error);
  });

  it('unreachable from a hub timeout: answered as sent, so the speaker\'s own state decides', async () => {
    const { svc, publishProgress } = makeService({ gateway: fakeGateway(() => {
      throw new InfrastructureError('playback hub /api/play timed out', { code: 'HUB_TIMEOUT' });
    }) });
    const result = await play(svc);
    expect(result).toMatchObject({ ok: true, delivery: 'playback-hub', hubAck: 'timeout' });
    expect(result.failedStep).toBeUndefined();
    expect(steps(publishProgress).at(-1)).toBe('load:done');
    expect(publishProgress.mock.calls.at(-1)[0].hubAck).toBe('timeout');
  });

  it('unreachable from a network error: the hub never got it, so it is refused in plain words', async () => {
    const { svc } = makeService({ gateway: fakeGateway(() => {
      throw new InfrastructureError('connect ECONNREFUSED', { code: 'HUB_NETWORK_ERROR' });
    }) });
    expect(await play(svc)).toMatchObject({ ok: false, failedStep: 'load', refusal: 'unreachable', error: "Couldn't reach the playback hub" });
  });

  it('not found: a colour the hub config does not have is refused in plain words', async () => {
    const { svc, gateway } = makeService({ device: speakerDevice('speaker-violet') });
    const result = await svc.execute('speaker-violet', { play: 'plex:100001' });
    expect(gateway.calls).toHaveLength(0);
    expect(result).toMatchObject({ ok: false, failedStep: 'load', refusal: 'unknown_target', error: "The playback hub doesn't know this speaker" });
  });

  it('validation: a command the use case rejects is refused in plain words', async () => {
    const sendHubCommand = { execute: vi.fn(async () => { throw new ValidationError('volume must be a number 0-100', { code: 'INVALID_PLAY_COMMAND' }); }) };
    const { svc } = makeService({ sendHubCommand });
    const result = await play(svc);
    expect(result).toMatchObject({ ok: false, failedStep: 'load', refusal: 'invalid-request', error: "The play request couldn't be read" });
  });

  describe('the agreed hub skip codes', () => {
    // Today's CommandResult only admits the older reasons and drops `message`;
    // the hub side widens both. Until it ships, a stand-in use case answers
    // with the agreed shape: { applied, skipped: [{ color, reason, message? }] }.
    const answering = (skipped) => ({ execute: vi.fn(async () => ({ applied: [], skipped })) });
    const plain = {
      unknown_target: "The playback hub doesn't know this speaker",
      session_ended: "The speaker's session ended before it could play",
      not_allowed: "The speaker isn't allowed to play this now",
      not_playing: "The speaker isn't playing",
      released: 'The playback hub has let go of this speaker',
      failed: "The speaker couldn't start",
    };
    for (const [reason, words] of Object.entries(plain)) {
      it(`${reason} without a message reads its plain words`, async () => {
        const { svc } = makeService({ sendHubCommand: answering([{ color: 'grey', reason }]) });
        expect(await play(svc)).toMatchObject({ ok: false, failedStep: 'load', refusal: reason, error: words });
      });
    }

    it('a skip\'s own message wins', async () => {
      const { svc } = makeService({ sendHubCommand: answering([
        { color: 'grey', reason: 'not_allowed', message: 'The upstairs speaker is off limits after nine.' },
      ]) });
      expect(await play(svc)).toMatchObject({ ok: false, refusal: 'not_allowed', error: 'The upstairs speaker is off limits after nine.' });
    });

    it('a skip for another colour does not refuse ours', async () => {
      const { svc } = makeService({ gateway: fakeGateway({ applied: ['grey'], skipped: [{ color: 'red', reason: 'contention' }] }) });
      expect(await play(svc)).toMatchObject({ ok: true, hubAck: 'applied' });
    });
  });

  it('no hub configured: refused at once, never sent down the screen path', async () => {
    const { svc, device, publishProgress } = makeService({ sendHubCommand: null });
    const result = await play(svc);
    expect(result).toMatchObject({ ok: false, failedStep: 'load', refusal: 'not-set-up', error: 'The playback hub is not set up' });
    expect(device.loadContent).not.toHaveBeenCalled();
    expect(device.prepareForContent).not.toHaveBeenCalled();
    expect(steps(publishProgress)).not.toContain('power:running');
  });

  it('a source the hub cannot play is refused before the hub is asked', async () => {
    const { svc, gateway } = makeService();
    for (const contentId of ['files:sounds/chime.mp3', 'youtube:abc123', 'hymn:113', 'plex:abc']) {
      const result = await play(svc, { play: contentId });
      expect(result).toMatchObject({ ok: false, refusal: 'unsupported-source', error: "This can't play on a speaker" });
    }
    expect(gateway.calls).toHaveLength(0);
  });

  it('an add or play-next is refused: a speaker has no queue to add to', async () => {
    const { svc, gateway } = makeService();
    const itemAction = { kind: 'add', operationId: 'op-2', tappedAt: 1, item: { contentId: 'plex:100003' } };
    const result = await play(svc, { queue: 'plex:100003', op: 'add', itemAction });
    expect(gateway.calls).toHaveLength(0);
    expect(result).toMatchObject({ ok: false, failedStep: 'load', refusal: 'no-queue' });
  });

  it('a play of several items as one queue (a History replay) is refused: a speaker plays one thing', async () => {
    const { svc, gateway } = makeService();
    const itemAction = { kind: 'playNow', operationId: 'op-3', tappedAt: 1, clearRest: true,
      item: { contentId: 'plex:100003' }, collectionItems: [{ contentId: 'plex:100003' }, { contentId: 'plex:100004' }] };
    const result = await play(svc, { play: 'plex:100003', itemAction });
    expect(gateway.calls).toHaveLength(0);
    expect(result).toMatchObject({ ok: false, failedStep: 'load', refusal: 'no-queue' });
    expect(typeof result.error).toBe('string');
    expect(result.error).not.toMatch(/no-queue/);
  });

  it('a play whose collection is a single item still plays it', async () => {
    const { svc, gateway } = makeService();
    const itemAction = { kind: 'playNow', operationId: 'op-4', tappedAt: 1,
      item: { contentId: 'plex:100003' }, collectionItems: [{ contentId: 'plex:100003' }] };
    const result = await play(svc, { play: 'plex:100003', itemAction });
    expect(result.refusal).toBeUndefined();
    expect(gateway.calls.length).toBeGreaterThan(0);
  });

  it('a load with nothing to play is refused without calling the hub', async () => {
    const { svc, gateway } = makeService();
    expect(await play(svc, { open: 'menu' })).toMatchObject({ ok: false, refusal: 'nothing-to-play' });
    expect(gateway.calls).toHaveLength(0);
  });

  // The real use case over a hub that announced `shuffle` and `start` (B9).
  const startReadyGateway = () => fakeGateway({ applied: ['grey'], skipped: [] }, { features: ['shuffle', 'start', 'skip_reasons', 'fast_play'] });
  const fromAlbum = (contentId, container = 'plex:461309') => ({ contentId, containerContentId: container });

  it('a move of a whole-playlist session plays the container from its current item, shuffled when the session was', async () => {
    const { svc, gateway } = makeService({ gateway: startReadyGateway() });
    const snapshot = {
      state: 'playing',
      currentItem: fromAlbum('plex:2002'),
      queue: { items: [fromAlbum('plex:2001'), fromAlbum('plex:2002'), fromAlbum('plex:2003')], currentIndex: 1 },
      config: { shuffle: true },
    };
    const result = await play(svc, {}, { dispatchId: 'd-3', adoptSnapshot: snapshot });
    expect(gateway.calls).toHaveLength(1);
    const { playCommand, colors } = gateway.calls[0];
    expect(colors).toEqual(['grey']);
    expect(playCommand.action).toBe('play');
    expect(playCommand.queue.toString()).toBe('plex:461309');
    expect(playCommand.start).toBe('plex:2002');
    expect(playCommand.shuffle).toBe(true);
    expect(result).toMatchObject({ ok: true, hubAck: 'applied' });
  });

  it('a hub that has not announced start: a move is refused as no-handoff (it would play from track 1)', async () => {
    const { svc, gateway } = makeService({ gateway: fakeGateway({ applied: ['grey'], skipped: [] }, { features: [] }) });
    const snapshot = { currentItem: fromAlbum('plex:2002'), queue: { items: [fromAlbum('plex:2001'), fromAlbum('plex:2002')] } };
    const result = await play(svc, {}, { dispatchId: 'd-3', adoptSnapshot: snapshot });
    expect(gateway.calls).toHaveLength(0);
    expect(result).toMatchObject({ ok: false, failedStep: 'load', refusal: 'no-handoff' });
    expect(result.error).toMatch(/can't take over a session/);
  });

  const refusedMove = async (snapshot) => {
    const { svc, gateway } = makeService({ gateway: startReadyGateway() });
    const result = await play(svc, {}, { dispatchId: 'd-4', adoptSnapshot: snapshot });
    expect(gateway.calls).toHaveLength(0);
    expect(result).toMatchObject({ ok: false, failedStep: 'load', refusal: 'handoff-unsupported' });
    expect(result.error).toMatch(/album or playlist from Plex/);
  };

  it('a session built from search (current item with no container, a later item from an album) is refused', async () => {
    await refusedMove({ currentItem: { contentId: 'plex:9' }, queue: { items: [{ contentId: 'plex:9' }, fromAlbum('plex:2001')] } });
  });

  it('a mixed queue is refused', async () => {
    await refusedMove({
      currentItem: fromAlbum('plex:2001'),
      queue: { items: [fromAlbum('plex:2001'), fromAlbum('plex:3001', 'plex:777')] },
    });
  });

  it('a single song started from an album page is refused (moving it would play the whole album)', async () => {
    const song = { contentId: 'plex:2002', playContext: { launchedFrom: { kind: 'album', id: 'plex:461309' } } };
    await refusedMove({ currentItem: song, queue: { items: [song] } });
  });

  it('songs added one at a time from an album page are refused (they carry launchedFrom, not a played container)', async () => {
    const song = (id) => ({ contentId: id, playContext: { launchedFrom: { kind: 'album', id: 'plex:461309' } } });
    await refusedMove({ currentItem: song('plex:2002'), queue: { items: [song('plex:2002'), song('plex:2003')] } });
  });

  it('a session that is not from a Plex container is refused in plain words', async () => {
    const file = { contentId: 'files:a.mp3', containerContentId: 'files:folder' };
    await refusedMove({ currentItem: file, queue: { items: [file, { ...file, contentId: 'files:b.mp3' }] } });
  });

  it('a shuffle item action and a start reach the hub command; SendHubCommand takes them without complaint', async () => {
    const execute = vi.fn(async () => ({ applied: ['grey'], skipped: [] }));
    const { svc } = makeService({ sendHubCommand: { execute } });
    const itemAction = JSON.stringify({ kind: 'shuffle', operationId: 'op-9', tappedAt: 1, item: { contentId: 'plex:461309' } });
    await play(svc, { play: 'plex:461309', itemAction, start: 'plex:2002' });
    expect(execute).toHaveBeenCalledWith(expect.objectContaining({ contentId: 'plex:461309', shuffle: true, start: 'plex:2002' }));
    execute.mockClear();
    await play(svc, { play: 'plex:461309', shuffle: '1' });
    expect(execute).toHaveBeenCalledWith(expect.objectContaining({ shuffle: true }));
    execute.mockClear();
    await play(svc, { play: 'plex:461309' });
    expect(execute.mock.calls[0][0]).not.toHaveProperty('shuffle');
    // The real use case destructures its input: the extra fields do not break a play.
    const { svc: real, gateway } = makeService();
    expect(await play(real, { play: 'plex:461309', shuffle: '1', start: 'plex:2002' })).toMatchObject({ ok: true });
    expect(gateway.calls).toHaveLength(1);
  });

  it('an undone tap is not sent to the hub', async () => {
    const { svc, gateway } = makeService();
    const result = await play(svc, { play: 'plex:100001' }, { isCancelled: () => true });
    expect(gateway.calls).toHaveLength(0);
    expect(result).toMatchObject({ ok: false, cancelled: true });
  });

  it('a screen device still runs the screen steps and never calls the hub', async () => {
    const device = screenDevice();
    const { svc, gateway, publishProgress } = makeService({ device });
    await svc.execute('test-screen', { play: 'plex:100001' });
    expect(gateway.calls).toHaveLength(0);
    expect(device.prepareForContent).toHaveBeenCalled();
    expect(steps(publishProgress)[0]).toBe('power:running');
  });

  it('a speaker-named device that is not a speaker is treated as a screen', async () => {
    const device = screenDevice('speaker-oddball');
    const { svc, gateway } = makeService({ device });
    await svc.execute('speaker-oddball', { play: 'plex:100001' });
    expect(gateway.calls).toHaveLength(0);
    expect(device.prepareForContent).toHaveBeenCalled();
  });
});
