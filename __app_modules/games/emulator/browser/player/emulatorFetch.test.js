import { describe, it, expect, vi } from 'vitest';

vi.mock("../../../../../frontend/src/lib/api.mjs", () => ({
  buildHeaders: (token) => ({ 'X-Daylight-Device': 'browser:abc', ...(token ? { Authorization: `Bearer ${token}` } : {}) }),
}));
const token = vi.hoisted(() => ({ value: null }));
vi.mock("../../../../../frontend/src/lib/auth.js", () => ({ getToken: () => token.value }));

import { createEmulatorFetch, requestDeviceHeaders } from "./emulatorFetch.js";

describe('createEmulatorFetch', () => {
  it('sends the host screen in place of the page id, plus the sign-in, keeping the caller\'s headers', async () => {
    token.value = 'tok';
    const fetchImpl = vi.fn(async () => ({ ok: true }));
    await createEmulatorFetch({ requestDevice: 'fleet:garage-tv', fetchImpl })('/api/v1/emulator/effects/x', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, keepalive: true,
    });
    expect(fetchImpl).toHaveBeenCalledWith('/api/v1/emulator/effects/x', {
      method: 'POST', keepalive: true,
      headers: { 'X-Daylight-Device': 'fleet:garage-tv', Authorization: 'Bearer tok', 'Content-Type': 'application/json' },
    });
  });

  it('without a host screen keeps the page\'s own id', async () => {
    token.value = null;
    const fetchImpl = vi.fn(async () => ({ ok: true }));
    await createEmulatorFetch({ fetchImpl })('/x');
    expect(fetchImpl.mock.calls[0][1].headers).toEqual({ 'X-Daylight-Device': 'browser:abc' });
    expect(requestDeviceHeaders(null)).toBeUndefined();
    expect(requestDeviceHeaders('fleet:a')).toEqual({ 'X-Daylight-Device': 'fleet:a' });
  });
});
