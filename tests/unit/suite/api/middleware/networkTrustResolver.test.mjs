// tests/unit/suite/api/middleware/networkTrustResolver.test.mjs
import { describe, it, expect, vi } from 'vitest';
import { networkTrustResolver } from '#api/middleware/networkTrustResolver.mjs';

// Runs an Express-style middleware and resolves once it calls next().
// A middleware that never calls next() leaves the promise pending, so the
// test times out and fails, the same verdict the old `done` callback gave.
function callNext(middleware, req, res) {
  return new Promise((resolve, reject) => {
    try { middleware(req, res, resolve); } catch (err) { reject(err); }
  });
}

function mockReq(ip, householdId = 'default') {
  return { ip, householdId, roles: [] };
}
function mockRes() {
  return {};
}

const householdRoles = { default: ['kiosk'] };

describe('networkTrustResolver', () => {
  it('assigns household roles for private IPv4 (192.168.x.x)', async () => {
    const middleware = networkTrustResolver({ householdRoles });
    const req = mockReq('192.168.1.100');
    await callNext(middleware, req, mockRes());
    expect(req.roles).toEqual(['sysadmin', 'kiosk']);
    expect(req.isLocal).toBe(true);
  });

  it('assigns household roles for private IPv4 (10.x.x.x)', async () => {
    const middleware = networkTrustResolver({ householdRoles });
    const req = mockReq('10.20.30.5');
    await callNext(middleware, req, mockRes());
    expect(req.roles).toEqual(['sysadmin', 'kiosk']);
  });

  it('assigns household roles for IPv6 loopback (::1)', async () => {
    const middleware = networkTrustResolver({ householdRoles });
    const req = mockReq('::1');
    await callNext(middleware, req, mockRes());
    expect(req.roles).toEqual(['sysadmin', 'kiosk']);
  });

  it('assigns household roles for IPv4-mapped IPv6 (::ffff:127.0.0.1)', async () => {
    const middleware = networkTrustResolver({ householdRoles });
    const req = mockReq('::ffff:127.0.0.1');
    await callNext(middleware, req, mockRes());
    expect(req.roles).toEqual(['sysadmin', 'kiosk']);
  });

  it('assigns household roles for IPv4-mapped private (::ffff:192.168.1.1)', async () => {
    const middleware = networkTrustResolver({ householdRoles });
    const req = mockReq('::ffff:192.168.1.1');
    await callNext(middleware, req, mockRes());
    expect(req.roles).toEqual(['sysadmin', 'kiosk']);
  });

  it('assigns empty roles for public IP', async () => {
    const middleware = networkTrustResolver({ householdRoles });
    const req = mockReq('8.8.8.8');
    await callNext(middleware, req, mockRes());
    expect(req.roles).toEqual([]);
    expect(req.isLocal).toBe(false);
  });

  it('uses householdId to look up roles', async () => {
    const roles = { default: ['kiosk'], other: ['kiosk', 'member'] };
    const middleware = networkTrustResolver({ householdRoles: roles });
    const req = mockReq('192.168.1.1', 'other');
    await callNext(middleware, req, mockRes());
    expect(req.roles).toEqual(['sysadmin', 'kiosk', 'member']);
  });

  it('assigns empty roles if household not in config', async () => {
    const middleware = networkTrustResolver({ householdRoles });
    const req = mockReq('192.168.1.1', 'unknown');
    await callNext(middleware, req, mockRes());
    expect(req.roles).toEqual(['sysadmin']);
  });
});
