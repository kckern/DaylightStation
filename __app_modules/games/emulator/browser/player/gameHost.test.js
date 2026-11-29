// @vitest-environment daylight-dom
import { describe, it, expect, vi } from 'vitest';

vi.mock("../../../../../frontend/src/lib/api.mjs", () => ({ DaylightAPI: vi.fn(), DaylightMediaPath: (p) => `/media${p}` }));
vi.mock("../../../../../frontend/src/lib/logging/Logger.js", () => ({ default: () => ({ child: () => ({ info(){}, debug(){}, warn(){}, error(){} }) }) }));

import { standaloneGameHost, resolveGameHost, deviceIdFromLocation, defaultPersonCard, DEFAULT_SURFACE, fleetRequestDevice, createMeteredStandaloneGate } from "./gameHost.js";

describe('standaloneGameHost defaults', () => {
  it('grants no household effects', () => {
    expect(standaloneGameHost({ deviceId: null }).createEffects).toBeNull();
  });

  it('plays anonymous: nobody current, nobody can be verified, verify never matches', async () => {
    const { identity } = standaloneGameHost({ deviceId: null });
    expect(identity.current()).toBeNull();
    expect(identity.current({ viewer: { userId: null, admitted: true } })).toBeNull();
    expect(identity.canVerify()).toBe(false);
    await expect(identity.verify('Save my game')).resolves.toEqual({ matched: false });
    expect(() => identity.cancel()).not.toThrow();
  });

  it('grants no admin gate, no prompt, no Bluetooth, no inventory, no overlay data', () => {
    const host = standaloneGameHost({ deviceId: null });
    expect(host.admission).toBeNull();
    expect(host.renderPrompt).toBeNull();
    expect(host.useBluetooth()).toBeNull();
    expect(host.btInventory).toBeNull();
    expect(host.overlayData).toBeUndefined();
  });

  it('plays free: the gate is open and always playable', () => {
    const gate = standaloneGameHost({ deviceId: null }).createGate({ id: 'g' }, { userId: null });
    expect(gate.mode).toBe('open');
    expect(gate.isPlayable()).toBe(true);
    expect(() => gate.tick(1)).not.toThrow();
  });

  it('reports as the browser emulator, under its own log namespace', () => {
    const host = standaloneGameHost({ deviceId: null });
    expect(host.surface).toBe(DEFAULT_SURFACE);
    expect(host.logNamespace).toBe('game-player');
    expect(typeof host.logger.info).toBe('function');
  });

  it('takes the meter device from ?device= when none is given', () => {
    expect(deviceIdFromLocation({ search: '?device=phone-1' })).toBe('phone-1');
    expect(deviceIdFromLocation({ search: '' })).toBeNull();
    expect(standaloneGameHost({ deviceId: 'tv' }).deviceId).toBe('tv');
    expect(standaloneGameHost({ deviceId: null }).deviceId).toBeNull();
  });

  it('names a person by id, with the photo by id', () => {
    expect(defaultPersonCard(null)).toBeNull();
    expect(defaultPersonCard('user_5')).toEqual({ userId: 'user_5', name: 'user_5', avatarSrc: '/media/static/img/users/user_5' });
  });

  it('full-bleed chrome; leaving goes back in history', () => {
    const back = vi.spyOn(globalThis.history, 'back').mockImplementation(() => {});
    const { chrome } = standaloneGameHost({ deviceId: null });
    expect(chrome.fullscreenClass()).toBe('fitness-emulator-fullscreen');
    chrome.onExit();
    expect(back).toHaveBeenCalledTimes(1);
    back.mockRestore();
  });
});

describe('resolveGameHost', () => {
  it('keeps what the host grants and fills the rest member by member', () => {
    const verify = vi.fn();
    const createEffects = vi.fn();
    const host = resolveGameHost({ deviceId: 'garage-tv', identity: { verify }, createEffects });
    expect(host.identity.verify).toBe(verify);
    expect(host.identity.current()).toBeNull();
    expect(host.createEffects).toBe(createEffects);
    expect(host.deviceId).toBe('garage-tv');
    expect(typeof host.chrome.fullscreenClass).toBe('function');
  });

  it('a missing host is the standalone host', () => {
    const host = resolveGameHost(undefined);
    expect(host.createEffects).toBeNull();
    expect(host.admission).toBeNull();
  });
});

describe('standalone identity and requests', () => {
  it('plays as the signed-in person the server named, and no one else', () => {
    const { identity } = standaloneGameHost({ deviceId: null });
    expect(identity.current({ viewer: { userId: 'user_5', screen: null, admitted: true } })).toBe('user_5');
  });

  it('speaks as a named screen only', () => {
    expect(fleetRequestDevice('office-tv')).toBe('fleet:office-tv');
    expect(fleetRequestDevice(null)).toBeNull();
    expect(fleetRequestDevice('a b')).toBeNull();
    expect(standaloneGameHost({ deviceId: 'office-tv' }).requestDevice).toBe('fleet:office-tv');
    expect(standaloneGameHost({ deviceId: 'browser-x', requestDevice: null }).requestDevice).toBeNull();
  });

  it('the standalone gate follows the server budget and stops when it is spent', () => {
    let feed;
    const gate = createMeteredStandaloneGate({ id: 'g' }, { subscribeBudget: (fn) => { feed = fn; return () => {}; } });
    expect(gate.mode).toBe('server-metered');
    expect(gate.isPlayable()).toBe(true);
    feed({ mode: 'remaining', ms: 0, stale: false });
    expect(gate.isPlayable()).toBe(false);
    expect(createMeteredStandaloneGate({ id: 'g' }, {}).mode).toBe('open');
  });
});
