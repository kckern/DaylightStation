import { describe, it, expect, beforeEach } from 'vitest';
import { SendHubCommand } from "../../../__app_modules/media/media/server/application/playback-hub/usecases/SendHubCommand.mjs";
import { FakeHubGateway } from "../../../__app_modules/media/media/server/application/playback-hub/test/FakeHubGateway.mjs";
import { FakeHubConfigRepository } from "../../../__app_modules/media/media/server/application/playback-hub/test/FakeHubConfigRepository.mjs";
import { HubConfig } from "../../../__app_modules/media/media/server/domain/playback-hub/entities/HubConfig.mjs";
import { HubDevice } from "../../../__app_modules/media/media/server/domain/playback-hub/entities/HubDevice.mjs";
import { SlotPosition } from "../../../__app_modules/media/media/server/domain/playback-hub/value-objects/SlotPosition.mjs";
import { SlotColor } from "../../../__app_modules/media/media/server/domain/playback-hub/value-objects/SlotColor.mjs";
import { SlotClass } from "../../../__app_modules/media/media/server/domain/playback-hub/value-objects/SlotClass.mjs";
import { VolumeBounds } from "../../../__app_modules/media/media/server/domain/playback-hub/value-objects/VolumeBounds.mjs";
import { CommandResult } from "../../../__app_modules/media/media/server/domain/playback-hub/value-objects/CommandResult.mjs";
import { ValidationError } from '../../../__backend/src/2_domains/core/errors/ValidationError.mjs';
import { EntityNotFoundError } from '../../../__backend/src/2_domains/core/errors/EntityNotFoundError.mjs';
import { InfrastructureError } from '../../../__backend/src/0_system/utils/errors/InfrastructureError.mjs';

const makeDevice = ({
  position = 1, color = 'red', mac = 'AA:BB:CC:00:30:07',
  cls = 'private', haEntityId = null, volumeBounds
} = {}) => new HubDevice({
  position: new SlotPosition(position),
  color: new SlotColor(color),
  mac,
  class: new SlotClass(cls),
  haEntityId,
  volumeBounds: volumeBounds || new VolumeBounds({})
});

const makeConfig = (devices) => new HubConfig({ devices });

describe('SendHubCommand', () => {
  let gateway, repo, useCase;

  beforeEach(() => {
    gateway = new FakeHubGateway();
    repo = new FakeHubConfigRepository();
    useCase = new SendHubCommand({
      headsetHubGateway: gateway,
      hubConfigRepository: repo
    });
  });

  it('single-target play with valid content → CommandResult.applied contains that color', async () => {
    repo.setConfig(makeConfig([
      makeDevice({ color: 'red' }),
      makeDevice({ position: 2, color: 'blue', mac: 'AA:BB:CC:00:30:08' })
    ]));
    gateway.setNextCommandResult(new CommandResult({ applied: ['red'], skipped: [] }));
    const result = await useCase.execute({
      action: 'play', target: 'red', contentId: '670208'
    });
    expect(result.applied).toContain('red');
    expect(gateway.lastCall.targets.map(d => d.color.value)).toEqual(['red']);
  });

  it('"all" target expands to every device color', async () => {
    repo.setConfig(makeConfig([
      makeDevice({ color: 'red' }),
      makeDevice({ position: 2, color: 'blue', mac: 'AA:BB:CC:00:30:08' }),
      makeDevice({
        position: 3, color: 'white', mac: 'AA:BB:CC:00:30:09',
        cls: 'public', haEntityId: 'switch.living_room'
      })
    ]));
    gateway.enqueueCommandResult(new CommandResult({ applied: ['red'], skipped: [] }));
    gateway.enqueueCommandResult(new CommandResult({ applied: ['blue'], skipped: [] }));
    gateway.enqueueCommandResult(new CommandResult({ applied: ['white'], skipped: [] }));
    const result = await useCase.execute({ action: 'stop', target: 'all' });
    expect([...result.applied].sort()).toEqual(['blue', 'red', 'white']);
    expect(gateway.calls.length).toBe(3);
  });

  it('"all-private" target → only private devices', async () => {
    repo.setConfig(makeConfig([
      makeDevice({ color: 'red', cls: 'private' }),
      makeDevice({ position: 2, color: 'blue', mac: 'AA:BB:CC:00:30:08', cls: 'private' }),
      makeDevice({
        position: 3, color: 'white', mac: 'AA:BB:CC:00:30:09',
        cls: 'public', haEntityId: 'switch.living_room'
      })
    ]));
    gateway.enqueueCommandResult(new CommandResult({ applied: ['red'], skipped: [] }));
    gateway.enqueueCommandResult(new CommandResult({ applied: ['blue'], skipped: [] }));
    const result = await useCase.execute({ action: 'stop', target: 'all-private' });
    expect([...result.applied].sort()).toEqual(['blue', 'red']);
    expect(gateway.calls.length).toBe(2);
  });

  it('"all-public" target → only public devices', async () => {
    repo.setConfig(makeConfig([
      makeDevice({ color: 'red', cls: 'private' }),
      makeDevice({
        position: 2, color: 'white', mac: 'AA:BB:CC:00:30:09',
        cls: 'public', haEntityId: 'switch.living_room'
      }),
      makeDevice({
        position: 3, color: 'green', mac: 'AA:BB:CC:00:30:10',
        cls: 'public', haEntityId: 'switch.kitchen'
      })
    ]));
    gateway.enqueueCommandResult(new CommandResult({ applied: ['white'], skipped: [] }));
    gateway.enqueueCommandResult(new CommandResult({ applied: ['green'], skipped: [] }));
    const result = await useCase.execute({ action: 'stop', target: 'all-public' });
    expect([...result.applied].sort()).toEqual(['green', 'white']);
    expect(gateway.calls.length).toBe(2);
  });

  it('comma-list target "red,blue" → both expanded', async () => {
    repo.setConfig(makeConfig([
      makeDevice({ color: 'red' }),
      makeDevice({ position: 2, color: 'blue', mac: 'AA:BB:CC:00:30:08' }),
      makeDevice({ position: 3, color: 'yellow', mac: 'AA:BB:CC:00:30:09' })
    ]));
    gateway.enqueueCommandResult(new CommandResult({ applied: ['red'], skipped: [] }));
    gateway.enqueueCommandResult(new CommandResult({ applied: ['blue'], skipped: [] }));
    const result = await useCase.execute({ action: 'stop', target: 'red,blue' });
    expect([...result.applied].sort()).toEqual(['blue', 'red']);
    expect(gateway.calls.length).toBe(2);
  });

  it('clamps volume above target max before sending', async () => {
    repo.setConfig(makeConfig([
      makeDevice({
        color: 'red',
        volumeBounds: new VolumeBounds({ max: 70 })
      })
    ]));
    gateway.setNextCommandResult(new CommandResult({ applied: ['red'], skipped: [] }));
    await useCase.execute({
      action: 'play', target: 'red', contentId: '670208', volume: 95
    });
    expect(gateway.lastCall.playCommand.volume).toBe(70);
  });

  it('a requested volume may reach the device explicit_max', async () => {
    repo.setConfig(makeConfig([
      makeDevice({
        color: 'red',
        volumeBounds: new VolumeBounds({ max: 70, explicit_max: 100 })
      })
    ]));
    gateway.setNextCommandResult(new CommandResult({ applied: ['red'], skipped: [] }));
    await useCase.execute({
      action: 'play', target: 'red', contentId: '670208', volume: 100
    });
    expect(gateway.lastCall.playCommand.volume).toBe(100);
  });

  it('does NOT clamp volume within bounds', async () => {
    repo.setConfig(makeConfig([
      makeDevice({
        color: 'red',
        volumeBounds: new VolumeBounds({ max: 70 })
      })
    ]));
    gateway.setNextCommandResult(new CommandResult({ applied: ['red'], skipped: [] }));
    await useCase.execute({
      action: 'play', target: 'red', contentId: '670208', volume: 50
    });
    expect(gateway.lastCall.playCommand.volume).toBe(50);
  });

  it('gateway 409 contention → propagated as skipped reason (no throw)', async () => {
    repo.setConfig(makeConfig([makeDevice({ color: 'red' })]));
    gateway.setNextCommandResult(new CommandResult({
      applied: [], skipped: [{ color: 'red', reason: 'contention' }]
    }));
    const result = await useCase.execute({
      action: 'play', target: 'red', contentId: '670208'
    });
    expect(result.applied).toEqual([]);
    expect(result.skipped).toEqual([{ color: 'red', reason: 'contention' }]);
  });

  it('unknown target color → EntityNotFoundError (not skipped silently)', async () => {
    repo.setConfig(makeConfig([makeDevice({ color: 'red' })]));
    await expect(useCase.execute({
      action: 'play', target: 'orange', contentId: '670208'
    })).rejects.toThrow(EntityNotFoundError);
  });

  it('unknown color in comma-list → EntityNotFoundError', async () => {
    repo.setConfig(makeConfig([makeDevice({ color: 'red' })]));
    await expect(useCase.execute({
      action: 'play', target: 'red,orange', contentId: '670208'
    })).rejects.toThrow(EntityNotFoundError);
  });

  it('gateway timeout → skipped[{reason:unreachable, cause:timeout}], loop continues', async () => {
    repo.setConfig(makeConfig([
      makeDevice({ color: 'red' }),
      makeDevice({ position: 2, color: 'blue', mac: 'AA:BB:CC:00:30:08' })
    ]));
    // First call (red) times out, second (blue) succeeds.
    gateway.setCommandError(new InfrastructureError('hub timeout', { code: 'HUB_TIMEOUT' }));
    gateway.enqueueCommandResult(new CommandResult({ applied: ['blue'], skipped: [] }));
    const result = await useCase.execute({ action: 'stop', target: 'red,blue' });
    expect(result.applied).toEqual(['blue']);
    expect(result.skipped).toEqual([{ color: 'red', reason: 'unreachable', cause: 'timeout' }]);
  });

  it('gateway network error → unreachable with cause:network, warned', async () => {
    const warns = [];
    const logger = { info() {}, warn: (evt, data) => warns.push([evt, data]) };
    useCase = new SendHubCommand({ headsetHubGateway: gateway, hubConfigRepository: repo, logger });
    repo.setConfig(makeConfig([makeDevice({ color: 'red' })]));
    gateway.setCommandError(new InfrastructureError('refused', { code: 'HUB_NETWORK_ERROR' }));
    const result = await useCase.execute({ action: 'stop', target: 'red' });
    expect(result.skipped).toEqual([{ color: 'red', reason: 'unreachable', cause: 'network' }]);
    expect(warns[0][0]).toBe('playback-hub.command.gateway_unreachable');
    expect(warns[0][1]).toMatchObject({ color: 'red', cause: 'network' });
  });

  it('old hub 500 (HUB_HTTP_ERROR) → failed with a message, not unreachable', async () => {
    repo.setConfig(makeConfig([makeDevice({ color: 'red' })]));
    gateway.setCommandError(new InfrastructureError('playback hub /api/play returned 500',
      { code: 'HUB_HTTP_ERROR', status: 500 }));
    const result = await useCase.execute({ action: 'pause', target: 'red' });
    expect(result.applied).toEqual([]);
    expect(result.skipped).toEqual([{ color: 'red', reason: 'failed',
      message: "red: the hub couldn't run that command (it may need an update)." }]);
  });

  it('old hub 500 message names the speaker by its label; the detail goes to the log', async () => {
    const warns = [];
    const logger = { info() {}, warn: (evt, data) => warns.push([evt, data]) };
    useCase = new SendHubCommand({ headsetHubGateway: gateway, hubConfigRepository: repo, logger });
    repo.setConfig(makeConfig([new HubDevice({
      position: new SlotPosition(1), color: new SlotColor('grey'), mac: 'AA:BB:CC:00:30:07',
      class: new SlotClass('private'), volumeBounds: new VolumeBounds({}), extras: { label: 'Bedroom Bulb Speaker' }
    })]));
    gateway.setCommandError(new InfrastructureError('playback hub /api/play returned 500', { code: 'HUB_HTTP_ERROR', status: 500 }));
    const result = await useCase.execute({ action: 'pause', target: 'grey' });
    expect(result.skipped[0].message).toBe("Bedroom Bulb Speaker: the hub couldn't run that command (it may need an update).");
    expect(warns.find(([e]) => e === 'playback-hub.command.hub_error')[1])
      .toMatchObject({ error: 'playback hub /api/play returned 500', status: 500 });
  });

  it("hub skip reasons and messages pass through; result shape only gains fields", async () => {
    repo.setConfig(makeConfig([makeDevice({ color: 'red' })]));
    gateway.setNextCommandResult(new CommandResult({
      applied: [],
      skipped: [{ color: 'red', reason: 'not_playing', message: "Red isn't playing anything to pause." }]
    }));
    const result = await useCase.execute({ action: 'pause', target: 'red' });
    expect(result.applied).toEqual([]);
    expect(result.skipped).toEqual([{ color: 'red', reason: 'not_playing', message: "Red isn't playing anything to pause." }]);
  });

  it('passes shuffle and start onto the PlayCommand (and through volume clamping)', async () => {
    repo.setConfig(makeConfig([makeDevice({ color: 'red', volumeBounds: new VolumeBounds({ default: 40, max: 50 }) })]));
    gateway.setNextCommandResult(new CommandResult({ applied: ['red'], skipped: [] }));
    await useCase.execute({ action: 'play', target: 'red', contentId: 'plex:582033', volume: 90, shuffle: true, start: 'plex:582034' });
    expect(gateway.lastCall.playCommand.volume).toBe(50);
    expect(gateway.lastCall.playCommand.shuffle).toBe(true);
    expect(gateway.lastCall.playCommand.start).toBe('plex:582034');
  });

  it('absent shuffle/start stay null', async () => {
    repo.setConfig(makeConfig([makeDevice({ color: 'red' })]));
    gateway.setNextCommandResult(new CommandResult({ applied: ['red'], skipped: [] }));
    await useCase.execute({ action: 'play', target: 'red', contentId: 'plex:1' });
    expect(gateway.lastCall.playCommand.shuffle).toBeNull();
    expect(gateway.lastCall.playCommand.start).toBeNull();
  });

  it('logs playback-hub.command.result with action, targets, applied, skipped reasons, ms', async () => {
    const infos = [];
    const logger = { info: (evt, data) => infos.push([evt, data]), warn() {} };
    useCase = new SendHubCommand({ headsetHubGateway: gateway, hubConfigRepository: repo, logger });
    repo.setConfig(makeConfig([makeDevice({ color: 'red' })]));
    gateway.setCommandError(new InfrastructureError('t', { code: 'HUB_TIMEOUT' }));
    await useCase.execute({ action: 'stop', target: 'red' });
    const [evt, data] = infos.find(([e]) => e === 'playback-hub.command.result');
    expect(evt).toBe('playback-hub.command.result');
    expect(data).toMatchObject({ action: 'stop', targets: ['red'], applied: [], skipped: ['red:unreachable:timeout'] });
    expect(typeof data.ms).toBe('number');
  });

  describe('supports', () => {
    it('false until the gateway has seen features', () => {
      expect(useCase.supports).toEqual({ shuffle: false, start: false });
    });
    it('true after the hub lists them', () => {
      gateway.setFeatures(['shuffle', 'start', 'skip_reasons', 'fast_play']);
      expect(useCase.supports).toEqual({ shuffle: true, start: true });
    });
    it('per feature', () => {
      gateway.setFeatures(['start']);
      expect(useCase.supports).toEqual({ shuffle: false, start: true });
    });
    it('a gateway with no features property → false', () => {
      const bare = { sendCommand: async () => new CommandResult({}) };
      const uc = new SendHubCommand({ headsetHubGateway: bare, hubConfigRepository: repo });
      expect(uc.supports).toEqual({ shuffle: false, start: false });
    });
  });

  it('action "play" without contentId → ValidationError (from PlayCommand)', async () => {
    repo.setConfig(makeConfig([makeDevice({ color: 'red' })]));
    await expect(useCase.execute({ action: 'play', target: 'red' }))
      .rejects.toThrow(ValidationError);
  });

  it('throws when constructed without dependencies', () => {
    expect(() => new SendHubCommand({})).toThrow(/headsetHubGateway/);
    expect(() => new SendHubCommand({ headsetHubGateway: gateway }))
      .toThrow(/hubConfigRepository/);
  });
});
