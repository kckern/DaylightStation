import { describe, it, expect, vi, beforeEach } from 'vitest';
import { LaunchService } from "../../../../__capabilities/device-dispatch/server/application/LaunchService.mjs";
import { ValidationError } from '#domains/core/errors/index.mjs';

describe('LaunchService', () => {
  let service;
  let mockCatalog;
  let mockLauncher;
  let mockAdapter;

  beforeEach(() => {
    mockAdapter = {
      getItem: vi.fn().mockResolvedValue({
        id: 'retroarch:n64/mario-kart-64',
        title: 'Mario Kart 64',
        launchIntent: {
          target: 'com.retroarch/Activity',
          params: { ROM: '/path/rom.n64' }
        }
      })
    };

    mockCatalog = {
      resolve: vi.fn().mockReturnValue({
        source: 'retroarch',
        localId: 'n64/mario-kart-64'
      }),
      getItem: (...args) => mockAdapter.getItem(...args),
    };

    mockLauncher = {
      canLaunch: vi.fn().mockResolvedValue(true),
      launch: vi.fn().mockResolvedValue({ ok: true })
    };

    service = new LaunchService({
      contentCatalog: mockCatalog,
      deviceLauncher: mockLauncher,
      logger: { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() }
    });
  });

  it('resolves content, validates device, and launches', async () => {
    const result = await service.launch({
      contentId: 'retroarch:n64/mario-kart-64',
      targetDeviceId: 'shield-tv'
    });

    expect(mockCatalog.resolve).toHaveBeenCalledWith('retroarch:n64/mario-kart-64');
    expect(mockAdapter.getItem).toHaveBeenCalledWith({ source: 'retroarch', localId: 'n64/mario-kart-64' });
    expect(mockLauncher.canLaunch).toHaveBeenCalledWith('shield-tv');
    expect(mockLauncher.launch).toHaveBeenCalledWith('shield-tv', {
      target: 'com.retroarch/Activity',
      params: { ROM: '/path/rom.n64' }
    });
    expect(result).toEqual(expect.objectContaining({
      success: true,
      contentId: 'retroarch:n64/mario-kart-64',
      targetDeviceId: 'shield-tv',
      title: 'Mario Kart 64'
    }));
  });

  it('resolves a direct-launch intent without invoking the device launcher', async () => {
    await expect(service.resolveIntent('retroarch:n64/mario-kart-64')).resolves.toEqual({
      target: 'com.retroarch/Activity',
      params: { ROM: '/path/rom.n64' }
    });

    expect(mockCatalog.resolve).toHaveBeenCalledWith('retroarch:n64/mario-kart-64');
    expect(mockLauncher.launch).not.toHaveBeenCalled();
  });

  describe('prepareLaunch hook', () => {
    function withPrepare(prepareLaunch) {
      return new LaunchService({
        contentCatalog: mockCatalog,
        deviceLauncher: mockLauncher,
        prepareLaunch,
        logger: { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() }
      });
    }

    it('runs before the device launch with the resolved item', async () => {
      const order = [];
      const prepareLaunch = vi.fn(async () => { order.push('prepare'); });
      mockLauncher.launch.mockImplementation(async () => { order.push('launch'); return { ok: true }; });
      await withPrepare(prepareLaunch).launch({ contentId: 'retroarch:n64/mario-kart-64', targetDeviceId: 'shield-tv' });
      expect(prepareLaunch).toHaveBeenCalledWith(expect.objectContaining({ title: 'Mario Kart 64' }));
      expect(order).toEqual(['prepare', 'launch']);
    });

    it('runs before an FKB intent is handed back', async () => {
      const prepareLaunch = vi.fn().mockResolvedValue(undefined);
      await withPrepare(prepareLaunch).resolveIntent('retroarch:n64/mario-kart-64');
      expect(prepareLaunch).toHaveBeenCalledTimes(1);
    });

    it('a throwing hook never blocks the launch', async () => {
      const prepareLaunch = vi.fn().mockRejectedValue(new Error('adb down'));
      const result = await withPrepare(prepareLaunch).launch({ contentId: 'retroarch:n64/mario-kart-64', targetDeviceId: 'shield-tv' });
      expect(result.success).toBe(true);
      expect(mockLauncher.launch).toHaveBeenCalled();
      await expect(withPrepare(prepareLaunch).resolveIntent('retroarch:n64/mario-kart-64'))
        .resolves.toEqual(expect.objectContaining({ target: 'com.retroarch/Activity' }));
    });
  });

  it('fails at composition time when the content catalog contract is missing', () => {
    expect(() => new LaunchService({
      contentRegistry: mockCatalog,
      deviceLauncher: mockLauncher,
    })).toThrow('LaunchService requires contentCatalog with resolve() and getItem()');
  });

  it('throws ValidationError when content has no launchIntent', async () => {
    mockAdapter.getItem.mockResolvedValue({ id: 'plex:123', title: 'Movie', launchIntent: null });

    await expect(service.launch({ contentId: 'plex:123', targetDeviceId: 'shield-tv' }))
      .rejects.toThrow(ValidationError);
  });

  it('throws ValidationError when device cannot launch', async () => {
    mockLauncher.canLaunch.mockResolvedValue(false);

    await expect(service.launch({ contentId: 'retroarch:n64/mario-kart-64', targetDeviceId: 'phone' }))
      .rejects.toThrow(ValidationError);
  });

  it('throws when content not found', async () => {
    mockAdapter.getItem.mockResolvedValue(null);

    await expect(service.launch({ contentId: 'retroarch:n64/missing', targetDeviceId: 'shield-tv' }))
      .rejects.toThrow();
  });

  describe('launch gate (may play start there?)', () => {
    const build = (launchGate, extra = {}) => new LaunchService({
      contentCatalog: mockCatalog, deviceLauncher: mockLauncher, launchGate,
      logger: { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() }, ...extra,
    });

    it('refuses with 403 PLAY_TIME_NEEDED and launches nothing when there is no paid time', async () => {
      const gate = vi.fn().mockResolvedValue({ allowed: false, reasons: ['no_play_time'] });
      const err = await build(gate).launch({ contentId: 'retroarch:n64/mario-kart-64', targetDeviceId: 'livingroom-tv' }).catch((e) => e);
      expect(err).toMatchObject({ status: 403, code: 'PLAY_TIME_NEEDED', details: { reasons: ['no_play_time'], deviceId: 'livingroom-tv' } });
      expect(gate).toHaveBeenCalledWith(expect.objectContaining({ contentId: 'retroarch:n64/mario-kart-64', deviceId: 'livingroom-tv' }));
      expect(mockLauncher.launch).not.toHaveBeenCalled();
    });

    it('other refusals are NOT_ELIGIBLE', async () => {
      const err = await build(async () => ({ allowed: false, reasons: ['outside_play_window'] })).launch({ contentId: 'retroarch:n64/mario-kart-64', targetDeviceId: 'livingroom-tv' }).catch((e) => e);
      expect(err).toMatchObject({ status: 403, code: 'NOT_ELIGIBLE' });
    });

    it('launches when the gate allows or has no opinion', async () => {
      await build(async () => ({ allowed: true, reasons: [] })).launch({ contentId: 'retroarch:n64/mario-kart-64', targetDeviceId: 'livingroom-tv' });
      await build(async () => null).launch({ contentId: 'retroarch:n64/mario-kart-64', targetDeviceId: 'livingroom-tv' });
      expect(mockLauncher.launch).toHaveBeenCalledTimes(2);
    });

    it('withholds the kiosk intent for the calling device, or the content constraint device', async () => {
      const gate = vi.fn().mockResolvedValue({ allowed: false, reasons: ['no_play_time'] });
      const prepareLaunch = vi.fn();
      const err = await build(gate, { prepareLaunch }).resolveIntent('retroarch:n64/mario-kart-64', undefined, { deviceId: 'livingroom-tv' }).catch((e) => e);
      expect(err).toMatchObject({ status: 403, code: 'PLAY_TIME_NEEDED' });
      expect(prepareLaunch).not.toHaveBeenCalled();

      mockAdapter.getItem.mockResolvedValue({ id: 'x', title: 'X', deviceConstraint: 'android', launchIntent: { target: 't/a', params: {} } });
      const svc = build(gate, { findDeviceByConstraint: () => 'livingroom-tv' });
      await expect(svc.resolveIntent('retroarch:n64/mario-kart-64')).rejects.toMatchObject({ code: 'PLAY_TIME_NEEDED' });
      expect(gate).toHaveBeenLastCalledWith(expect.objectContaining({ deviceId: 'livingroom-tv' }));
    });

    it('hands the intent over when allowed', async () => {
      const intent = await build(async () => ({ allowed: true })).resolveIntent('retroarch:n64/mario-kart-64', undefined, { deviceId: 'livingroom-tv' });
      expect(intent).toEqual({ target: 'com.retroarch/Activity', params: { ROM: '/path/rom.n64' } });
    });
  });
});
